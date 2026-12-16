// Output naming for copied assets: lowercase kebab-case, no spaces or parentheses.

/** "Kenney Future.ttf" → "kenney-future.ttf"; "arrowDown.png" → "arrow-down.png"; "a_b (2).PNG" → "a-b-2.png". */
export function kebabFileName(fileName) {
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot).toLowerCase() : '';
  const kebab = stem
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!kebab) throw new Error(`file name ${JSON.stringify(fileName)} has no usable characters`);
  return kebab + ext;
}

/**
 * Plans output files: items are `{ source, dir, name }`, outputs land at `<dir>/<kebab(name)>`.
 * Throws when two different sources map to the same output path (the message lists both).
 * Returns `{ source, out }` in input order.
 */
export function planOutputs(items, outName = kebabFileName) {
  const byOut = new Map();
  const planned = [];
  for (const { source, dir, name } of items) {
    const out = `${dir.replace(/\/+$/, '')}/${outName(name)}`;
    const prev = byOut.get(out);
    if (prev !== undefined) {
      if (prev === source) continue;
      throw new Error(`output name collision: ${out} <- ${prev} and ${source}`);
    }
    byOut.set(out, source);
    planned.push({ source, out });
  }
  return planned;
}
