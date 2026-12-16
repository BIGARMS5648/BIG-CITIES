// Save files for download and upload.
//
// Container (then gzip-compressed as a whole):
//   'BIGCITY1' (8 ASCII bytes) | uint32 LE header length | UTF-8 JSON header | payload
// The header is the SaveData with every typed array replaced by a descriptor
//   { "$ta": "Uint8Array", "off": <byte offset into the payload>, "len": <element count> }
// and the payload is the raw bytes of those arrays one after another. Import never trusts the
// file: size cap, magic, descriptor bounds, known constructors only, no prototype keys.
import { Gunzip, gzipSync } from 'fflate';
import type { SaveData, SaveMeta } from '../sim/save/format';
import { SaveError, migrate } from '../sim/save/migrate';

export const MAGIC = 'BIGCITY1';
/** Files above this size are rejected before they are read. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
/** Upper bound for the decompressed container (guards against decompression bombs). */
export const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
const MAX_DEPTH = 64;
const PREAMBLE = MAGIC.length + 4;

/** Typed-array constructors a file may contain, with their element size. */
const ARRAY_TYPES = {
  Uint8Array: { ctor: Uint8Array, size: 1 }, Uint8ClampedArray: { ctor: Uint8ClampedArray, size: 1 }, Int8Array: { ctor: Int8Array, size: 1 },
  Uint16Array: { ctor: Uint16Array, size: 2 }, Int16Array: { ctor: Int16Array, size: 2 },
  Uint32Array: { ctor: Uint32Array, size: 4 }, Int32Array: { ctor: Int32Array, size: 4 }, Float32Array: { ctor: Float32Array, size: 4 },
  Float64Array: { ctor: Float64Array, size: 8 },
} as const;
type ArrayTypeName = keyof typeof ARRAY_TYPES;
const arrayType = (name: unknown) => (typeof name === 'string' && Object.hasOwn(ARRAY_TYPES, name) ? ARRAY_TYPES[name as ArrayTypeName] : undefined);

// ---- compression -------------------------------------------------------------------------------

export interface Codec {
  gzip(bytes: Uint8Array): Promise<Uint8Array>;
  /** Throws SaveError('corrupt') on invalid input or when the output would exceed `maxBytes`. */
  gunzip(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array>;
}

const tooBig = () => new SaveError('corrupt', 'Corrupt save file: unpacked size is too large');
const notGzip = (cause?: unknown) => new SaveError('corrupt', 'Corrupt save file: not a valid gzip stream', { cause });

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** fflate: works everywhere. `mtime: 0` keeps the output reproducible. */
export const fflateCodec: Codec = {
  gzip: (bytes) => Promise.resolve(gzipSync(bytes, { level: 6, mtime: 0 })),
  gunzip: (bytes, maxBytes) => new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const g = new Gunzip((chunk) => {
      total += chunk.length;
      if (total > maxBytes) { g.ondata = () => {}; reject(tooBig()); return; }
      chunks.push(chunk);
    });
    try {
      g.push(bytes, true);
    } catch (e) {
      reject(notGzip(e));
      return;
    }
    if (total <= maxBytes) resolve(concat(chunks, total));
  }),
};

async function drain(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { await reader.cancel().catch(() => {}); throw tooBig(); }
    chunks.push(value);
  }
  return concat(chunks, total);
}

/** The browser's CompressionStream codec, or undefined where it does not exist. */
export function nativeCodec(): Codec | undefined {
  if (typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined') return undefined;
  const pipe = (bytes: Uint8Array, t: CompressionStream | DecompressionStream) =>
    new Blob([bytes as BlobPart]).stream().pipeThrough(t as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return {
    gzip: (bytes) => drain(pipe(bytes, new CompressionStream('gzip')), Infinity),
    gunzip: async (bytes, maxBytes) => {
      try {
        return await drain(pipe(bytes, new DecompressionStream('gzip')), maxBytes);
      } catch (e) {
        throw e instanceof SaveError ? e : notGzip(e);
      }
    },
  };
}

const defaultCodec = (): Codec => nativeCodec() ?? fflateCodec;

// ---- export ------------------------------------------------------------------------------------

function typedName(v: unknown): ArrayTypeName | undefined {
  if (!ArrayBuffer.isView(v)) return undefined;
  const tag = Object.prototype.toString.call(v).slice(8, -1);
  return Object.hasOwn(ARRAY_TYPES, tag) ? (tag as ArrayTypeName) : undefined;
}

/** A JSON-ready copy of `value` with typed arrays replaced by descriptors; their bytes go to `arrays`. */
function extract(value: unknown, arrays: { name: ArrayTypeName; view: Uint8Array }[], state: { bytes: number }, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new SaveError('io', 'Cannot export: state is nested too deeply');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map((v) => extract(v, arrays, state, depth + 1));
  const name = typedName(value);
  if (name) {
    const t = value as ArrayBufferView & { length: number };
    const desc = { $ta: name, off: state.bytes, len: t.length };
    arrays.push({ name, view: new Uint8Array(t.buffer, t.byteOffset, t.byteLength) });
    state.bytes += t.byteLength;
    return desc;
  }
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = extract(v, arrays, state, depth + 1);
    return out;
  }
  throw new SaveError('io', `Cannot export: unsupported value of type ${typeof value}`);
}

export async function exportToBlob(data: SaveData, codec: Codec = defaultCodec()): Promise<Blob> {
  const arrays: { name: ArrayTypeName; view: Uint8Array }[] = [];
  const state = { bytes: 0 };
  const header = new TextEncoder().encode(JSON.stringify(extract(data, arrays, state, 0)));
  const out = new Uint8Array(PREAMBLE + header.length + state.bytes);
  out.set(new TextEncoder().encode(MAGIC));
  new DataView(out.buffer).setUint32(MAGIC.length, header.length, true);
  out.set(header, PREAMBLE);
  let at = PREAMBLE + header.length;
  for (const a of arrays) { out.set(a.view, at); at += a.view.length; }
  try {
    return new Blob([(await codec.gzip(out)) as BlobPart], { type: 'application/octet-stream' });
  } catch (e) {
    throw e instanceof SaveError ? e : new SaveError('io', 'Cannot export: compression failed', { cause: e });
  }
}

/** `<name sanitised to [A-Za-z0-9가-힣_-], max 40>-day<day>.bigcity` */
export function exportFileName(meta: Pick<SaveMeta, 'name' | 'day'>): string {
  const name = meta.name.replace(/[^A-Za-z0-9가-힣_-]/g, '').slice(0, 40) || 'city';
  return `${name}-day${Math.max(0, Math.floor(meta.day))}.bigcity`;
}

// ---- import ------------------------------------------------------------------------------------

const bad = (what: string): never => { throw new SaveError('corrupt', `Corrupt save file: ${what}`); };
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Rebuilds the header into plain data, resolving descriptors against the payload. */
function revive(value: unknown, payload: Uint8Array, depth: number): unknown {
  if (depth > MAX_DEPTH) return bad('nested too deeply');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : bad('non-finite number');
  if (Array.isArray(value)) return value.map((v) => revive(v, payload, depth + 1));
  if (typeof value !== 'object') return bad('unexpected value');
  const rec = value as Record<string, unknown>;
  if (Object.hasOwn(rec, '$ta')) {
    const keys = Object.keys(rec);
    const t = arrayType(rec.$ta);
    if (keys.length !== 3 || !t || !isNonNegInt(rec.off) || !isNonNegInt(rec.len)) return bad('bad array descriptor');
    const byteLength = rec.len * t.size;
    if (!Number.isSafeInteger(byteLength) || rec.off + byteLength > payload.length) return bad('array descriptor outside the payload');
    // Copy into a fresh, aligned buffer: the result owns its memory and alignment is irrelevant.
    return new t.ctor(payload.slice(rec.off, rec.off + byteLength).buffer);
  }
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(rec)) {
    if (k === '__proto__') return bad('forbidden key');
    out[k] = revive(rec[k], payload, depth + 1);
  }
  return out;
}

/** Decodes the bytes of a save file (as written by exportToBlob) into SaveData of the current version. */
export async function importFromBytes(bytes: Uint8Array, codec: Codec = defaultCodec(), maxUnpacked = MAX_UNPACKED_BYTES): Promise<SaveData> {
  if (bytes.length > MAX_FILE_BYTES) bad('file is too large');
  const raw = await codec.gunzip(bytes, maxUnpacked);
  if (raw.length < PREAMBLE) bad('too short');
  for (let i = 0; i < MAGIC.length; i++) if (raw[i] !== MAGIC.charCodeAt(i)) bad('not a BIG CITIES save file');
  const headerLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(MAGIC.length, true);
  if (headerLen > raw.length - PREAMBLE) bad('header length exceeds the file');
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(PREAMBLE, PREAMBLE + headerLen)));
  } catch (e) {
    throw new SaveError('corrupt', 'Corrupt save file: unreadable header', { cause: e });
  }
  return migrate(revive(header, raw.subarray(PREAMBLE + headerLen), 0));
}

/** Reads a user-supplied file. Rejects anything that is not a valid, current-or-older save. */
export async function importFromFile(file: Blob, codec?: Codec): Promise<SaveData> {
  if (file.size > MAX_FILE_BYTES) bad('file is too large');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (e) {
    throw new SaveError('io', 'Cannot read the file', { cause: e });
  }
  return importFromBytes(bytes, codec);
}
