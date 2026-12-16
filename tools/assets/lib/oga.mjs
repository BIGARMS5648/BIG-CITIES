// Rules for sources downloaded from opengameart.org (music and ambience): which URLs are allowed, how a
// download is named in .cache/dl/<slug>/, and what a source entry in assets-src/sources.json must contain.
// Everything here is pure; the network and file work lives in fetch.mjs.

export const OGA_HOST = 'opengameart.org';
/** A download over this size is refused. */
export const OGA_MAX_BYTES = 40_000_000;
/** Source kinds that come from opengameart.org instead of kenney.nl. */
export const OGA_KINDS = ['music', 'ambience'];

export const isOgaSource = (source) => OGA_KINDS.includes(source?.kind);

/** `A%20cup%20of%20tea_0.mp3` → `A_cup_of_tea_0.mp3`: the file name used under .cache/dl/<slug>/. */
export function localFileName(url) {
  const last = new URL(url).pathname.split('/').pop() ?? '';
  const name = decodeURIComponent(last).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/_{2,}/g, '_');
  if (!name || name.startsWith('.')) throw new Error(`cannot derive a file name from ${url}`);
  return name;
}

/**
 * Throws a descriptive error when an OpenGameArt source entry is not acceptable:
 * https and the one allowed host only, a /content/<slug> page that matches the slug, CC0 only,
 * downloads that live under /sites/default/files/, unique local names, sha256 (when present) in hex.
 */
export function checkOgaSource(source) {
  const fail = (msg) => {
    throw new Error(`source ${JSON.stringify(source?.slug)}: ${msg}`);
  };
  if (!isOgaSource(source)) fail(`kind must be one of ${OGA_KINDS.join(', ')}`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(source.slug ?? '')) fail('slug must be lowercase kebab-case');
  if (source.license !== 'CC0-1.0') fail(`licence ${JSON.stringify(source.license)} is not CC0-1.0`);
  let page;
  try {
    page = new URL(source.page);
  } catch {
    return fail('page is not a URL');
  }
  if (page.protocol !== 'https:' || page.hostname !== OGA_HOST || page.port) fail(`page must be on https://${OGA_HOST}`);
  if (page.pathname !== `/content/${source.slug}` || page.search || page.hash) fail(`page must be https://${OGA_HOST}/content/${source.slug}`);
  if (!Array.isArray(source.files) || !source.files.length) fail('files must be a non-empty list');
  const names = new Set();
  for (const f of source.files) {
    let u;
    try {
      u = new URL(f?.url);
    } catch {
      return fail(`file url ${JSON.stringify(f?.url)} is not a URL`);
    }
    if (u.protocol !== 'https:' || u.hostname !== OGA_HOST || u.port || u.username || u.search || u.hash) fail(`file url must be a plain https://${OGA_HOST}/... URL: ${f.url}`);
    if (!u.pathname.startsWith('/sites/default/files/')) fail(`file url must be under /sites/default/files/: ${f.url}`);
    if (f.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(f.sha256)) fail(`sha256 of ${f.url} is not 64 hex digits`);
    const name = localFileName(f.url);
    if (names.has(name)) fail(`two files map to the local name ${name}`);
    names.add(name);
  }
}
