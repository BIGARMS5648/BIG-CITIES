// Turns the selection data (assets-src/select.json) plus the file lists of the extracted packs into a copy plan.
import { matchGlob } from './glob.mjs';
import { kebabFileName, planOutputs } from './names.mjs';

/**
 * entries: `{ pack, from, to, rename? }`; filesByPack: pack → relative paths inside its extracted folder.
 * Output: `[{ pack, rel, out }]` with `out` relative to public/assets/ (`<to>/<kebab name>`, extension from `ext` if given).
 * Throws when an entry names an unknown pack, matches nothing, or two sources land on one output name.
 */
export function planSelection(entries, filesByPack, ext) {
  const items = [];
  for (const e of entries) {
    const files = filesByPack[e.pack];
    if (!files) throw new Error(`select: unknown pack "${e.pack}"`);
    if (e.rename !== undefined && e.rename !== 'kebab') throw new Error(`select: unsupported rename ${JSON.stringify(e.rename)} for ${e.pack}`);
    const hits = files.filter((f) => matchGlob(e.from, f)).sort();
    if (!hits.length) throw new Error(`select: "${e.pack}:${e.from}" matches no file`);
    for (const rel of hits) items.push({ source: `${e.pack}:${rel}`, dir: e.to, name: rel.slice(rel.lastIndexOf('/') + 1) });
  }
  const outName = (name) => {
    const k = kebabFileName(name);
    return ext ? k.replace(/\.[^.]*$/, ext) : k;
  };
  return planOutputs(items, outName).map(({ source, out }) => {
    const i = source.indexOf(':');
    return { pack: source.slice(0, i), rel: source.slice(i + 1), out };
  });
}
