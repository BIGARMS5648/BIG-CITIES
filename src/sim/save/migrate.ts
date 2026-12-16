// Reading a save of any version: shape check, defaults for missing metadata, then the
// migration chain up to SAVE_VERSION. Everything that can go wrong is a SaveError.
import { PRESET_IDS } from '../mapgen/presets';
import { SAVE_VERSION, type SaveData, type SaveMeta } from './format';

export type SaveErrorKind = 'corrupt' | 'too-new' | 'quota' | 'io' | 'not-found';

/** Every failure of loading, storing, exporting or importing a save. `kind` is the stable, machine-readable part. */
export class SaveError extends Error {
  constructor(readonly kind: SaveErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SaveError';
  }
}

/** One step per source version: `MIGRATIONS[v]` turns a version-v save into version v + 1. Empty until version 2 exists. */
export type Migration = (data: SaveData) => SaveData;
export const MIGRATIONS: Record<number, Migration> = {};

export const MAX_NAME_LENGTH = 40;
const MAX_THUMB_LENGTH = 400_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finiteOr = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Display name: free text, trimmed, at most MAX_NAME_LENGTH characters (code points). */
export function cleanName(v: unknown): string {
  return typeof v === 'string' ? Array.from(v.trim()).slice(0, MAX_NAME_LENGTH).join('').trim() : '';
}

/** Copies the known metadata fields, filling missing or unusable ones with safe defaults. Never throws. */
export function normalizeMeta(raw: unknown): SaveMeta {
  const m = isObject(raw) ? raw : {};
  const meta: SaveMeta = {
    name: cleanName(m.name),
    population: Math.max(0, finiteOr(m.population, 0)),
    day: Math.max(0, finiteOr(m.day, 0)),
    savedAt: Math.max(0, finiteOr(m.savedAt, 0)),
    preset: PRESET_IDS.find((p) => p === m.preset) ?? 'plains',
  };
  if (typeof m.thumb === 'string' && m.thumb.startsWith('data:image/') && m.thumb.length <= MAX_THUMB_LENGTH) meta.thumb = m.thumb;
  return meta;
}

/** The testable core of `migrate`: runs `migrations[v]` for v = data.version … target − 1. */
export function migrateWith(data: unknown, migrations: Record<number, Migration>, target: number): SaveData {
  if (!isObject(data)) throw new SaveError('corrupt', 'Corrupt save: not an object');
  const v = data.version;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new SaveError('corrupt', `Corrupt save: invalid version ${String(v)}`);
  if (v > target) throw new SaveError('too-new', `Save version ${v} is newer than this game supports (${target})`);
  if (!isObject(data.state)) throw new SaveError('corrupt', 'Corrupt save: state is not an object');
  // A fresh object with known keys only: nothing else of the input travels on.
  let cur: SaveData = { version: v, meta: normalizeMeta(data.meta), state: data.state };
  for (let from = v; from < target; from++) {
    const step = Object.hasOwn(migrations, from) ? migrations[from] : undefined;
    if (!step) throw new SaveError('corrupt', `Corrupt save: no migration from version ${from}`);
    let next: SaveData;
    try {
      next = step(cur);
    } catch (e) {
      if (e instanceof SaveError) throw e;
      throw new SaveError('corrupt', `Corrupt save: migration from version ${from} failed`, { cause: e });
    }
    if (!isObject(next) || next.version !== from + 1 || !isObject(next.state)) {
      throw new SaveError('corrupt', `Corrupt save: migration from version ${from} returned a bad result`);
    }
    cur = { version: next.version, meta: normalizeMeta(next.meta), state: next.state };
  }
  return cur;
}

/** Any save → a current-version SaveData, or a SaveError ('corrupt' | 'too-new'). Does not look inside `state`. */
export function migrate(data: unknown): SaveData {
  return migrateWith(data, MIGRATIONS, SAVE_VERSION);
}
