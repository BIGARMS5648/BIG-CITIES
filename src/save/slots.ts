// Save slots: three rotating autosaves (`auto-0..2`) and manual slots (`manual-<n>`), kept in
// IndexedDB, or in memory (with `persistent: false`) when IndexedDB is not usable.
// The slot name is the key; the player's free-text name lives in `meta.name` only.
import { SaveError, migrate, normalizeMeta } from '../sim/save/migrate';
import type { SaveData, SaveMeta } from '../sim/save/format';
import { DEFAULT_BLOCKED_MS, IdbBackend, openDatabase, toSaveError } from './idb';

export interface SlotInfo { slot: string; kind: 'auto' | 'manual'; meta: SaveMeta; bytes: number }

export interface SlotStore {
  /** Newest first. Reads only the small meta rows. */
  list(): Promise<SlotInfo[]>;
  /** Atomic: a failed write leaves the previous contents of the slot readable. */
  write(slot: string, data: SaveData): Promise<SlotInfo>;
  /** Migrates; rejects with SaveError 'not-found' | 'corrupt' | 'too-new' | 'io'. */
  read(slot: string): Promise<SaveData>;
  remove(slot: string): Promise<void>;
  /** Writes to the auto slot with the oldest `savedAt` (or the first unused one). */
  autosave(data: SaveData): Promise<SlotInfo>;
  /** The smallest unused `manual-<n>`, n ≥ 1. */
  nextManualSlot(): Promise<string>;
  /** Other slots for the "load failed" screen: autosaves first, then manual, each newest first. */
  recoveryCandidates(failedSlot: string): Promise<SlotInfo[]>;
  /** False when saves only live in memory and are lost on reload. */
  readonly persistent: boolean;
}

/** The storage primitives the two implementations provide; the slot logic is shared. */
export interface SlotBackend {
  readonly persistent: boolean;
  infos(): Promise<unknown[]>;
  /** The stored value, or undefined when the slot is empty. */
  load(slot: string): Promise<unknown>;
  /** All-or-nothing replacement of the slot's data and meta row. */
  commit(slot: string, data: unknown, info: SlotInfo): Promise<void>;
  delete(slot: string): Promise<void>;
}

export const AUTO_SLOTS = ['auto-0', 'auto-1', 'auto-2'] as const;
const SLOT_NAME = /^(?:auto-[0-2]|manual-[1-9][0-9]{0,5})$/;
const isAuto = (slot: string) => slot.startsWith('auto-');

/** Approximate stored size: bytes of all typed arrays plus the JSON length of everything else. */
export function approxBytes(value: unknown): number {
  let typed = 0;
  try {
    const json = JSON.stringify(value, (_k, v) => {
      if (ArrayBuffer.isView(v)) { typed += v.byteLength; return 0; }
      return v;
    });
    return typed + (json?.length ?? 0);
  } catch {
    return typed;
  }
}

/** A meta row read from storage, rebuilt from known fields; undefined when it is not a usable row. */
function sanitizeInfo(raw: unknown): SlotInfo | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.slot !== 'string' || !SLOT_NAME.test(r.slot)) return undefined;
  return { slot: r.slot, kind: isAuto(r.slot) ? 'auto' : 'manual', meta: normalizeMeta(r.meta), bytes: typeof r.bytes === 'number' && Number.isFinite(r.bytes) ? r.bytes : 0 };
}

const newestFirst = (a: SlotInfo, b: SlotInfo) => b.meta.savedAt - a.meta.savedAt || (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0);

function checkSlot(slot: string): void {
  if (typeof slot !== 'string' || !SLOT_NAME.test(slot)) throw new SaveError('io', `Invalid slot name: ${String(slot)}`);
}

class Slots implements SlotStore {
  private queue: Promise<unknown> = Promise.resolve();
  private persistAsked = false;
  constructor(private readonly backend: SlotBackend) {}

  get persistent(): boolean { return this.backend.persistent; }

  /** Mutations run one at a time, so concurrent autosaves cannot pick the same slot. */
  private serial<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op, op);
    this.queue = run.catch(() => {});
    return run;
  }

  async list(): Promise<SlotInfo[]> {
    const rows = await this.backend.infos();
    return rows.map(sanitizeInfo).filter((i): i is SlotInfo => i !== undefined).sort(newestFirst);
  }

  write(slot: string, data: SaveData): Promise<SlotInfo> {
    return this.serial(() => this.put(slot, data));
  }

  private async put(slot: string, data: SaveData): Promise<SlotInfo> {
    checkSlot(slot);
    if (typeof data !== 'object' || data === null || !Number.isInteger(data.version) || data.version < 1) {
      throw new SaveError('corrupt', 'Cannot save: not a save');
    }
    const meta = normalizeMeta(data.meta);
    const info: SlotInfo = { slot, kind: isAuto(slot) ? 'auto' : 'manual', meta, bytes: approxBytes(data.state) + approxBytes(meta) };
    await this.backend.commit(slot, { version: data.version, meta, state: data.state }, info);
    if (!isAuto(slot)) this.askPersistOnce();
    return info;
  }

  /** Best effort, once: ask the browser not to evict our data. */
  private askPersistOnce(): void {
    if (this.persistAsked || !this.backend.persistent) return;
    this.persistAsked = true;
    try {
      void Promise.resolve(globalThis.navigator?.storage?.persist?.()).catch(() => {});
    } catch { /* not available here */ }
  }

  async read(slot: string): Promise<SaveData> {
    checkSlot(slot);
    const raw = await this.backend.load(slot);
    if (raw === undefined) throw new SaveError('not-found', `No save in slot ${slot}`);
    return migrate(raw);
  }

  remove(slot: string): Promise<void> {
    return this.serial(async () => { checkSlot(slot); await this.backend.delete(slot); });
  }

  autosave(data: SaveData): Promise<SlotInfo> {
    return this.serial(async () => {
      const used = new Map((await this.list()).filter((i) => i.kind === 'auto').map((i) => [i.slot, i]));
      const free = AUTO_SLOTS.find((s) => !used.has(s));
      const oldest = [...used.values()].sort((a, b) => a.meta.savedAt - b.meta.savedAt || (a.slot < b.slot ? -1 : 1))[0];
      return this.put(free ?? oldest.slot, data);
    });
  }

  async nextManualSlot(): Promise<string> {
    const taken = new Set((await this.list()).map((i) => i.slot));
    for (let n = 1; ; n++) if (!taken.has(`manual-${n}`)) return `manual-${n}`;
  }

  async recoveryCandidates(failedSlot: string): Promise<SlotInfo[]> {
    const others = (await this.list()).filter((i) => i.slot !== failedSlot);
    return [...others.filter((i) => i.kind === 'auto'), ...others.filter((i) => i.kind === 'manual')];
  }
}

class MemoryBackend implements SlotBackend {
  readonly persistent = false;
  private rows = new Map<string, { data: unknown; info: SlotInfo }>();
  infos(): Promise<unknown[]> { return Promise.resolve([...this.rows.values()].map((r) => r.info)); }
  load(slot: string): Promise<unknown> {
    const row = this.rows.get(slot);
    return Promise.resolve(row === undefined ? undefined : structuredClone(row.data));
  }
  async commit(slot: string, data: unknown, info: SlotInfo): Promise<void> {
    try {
      this.rows.set(slot, { data: structuredClone(data), info });
    } catch (e) {
      throw toSaveError(e, 'Cannot write the save');
    }
  }
  delete(slot: string): Promise<void> { this.rows.delete(slot); return Promise.resolve(); }
}

/** A store that keeps saves in memory only (`persistent: false`). */
export function openMemoryStore(): Promise<SlotStore> {
  return Promise.resolve(new Slots(new MemoryBackend()));
}

export interface OpenOptions {
  /** Defaults to the global `indexedDB`; null or undefined forces the memory store. */
  factory?: IDBFactory | null;
  /** How long to wait for a blocked open before giving up (default 3000). */
  blockedMs?: number;
}

/**
 * The IndexedDB slot store, or the memory store (persistent: false) when IndexedDB is missing,
 * throws, fails or stays blocked. Interrupted writes (`tmp:*` keys) are cleaned up here.
 */
export async function openSlotStore(opts: OpenOptions = {}): Promise<SlotStore> {
  const factory = 'factory' in opts ? opts.factory : (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  if (!factory) return openMemoryStore();
  try {
    const backend = new IdbBackend(await openDatabase(factory, opts.blockedMs ?? DEFAULT_BLOCKED_MS));
    await backend.clearStaging().catch(() => {});
    return new Slots(backend);
  } catch {
    return openMemoryStore();
  }
}
