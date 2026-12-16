// Small file-system helpers shared by the asset tools.
import fs from 'node:fs';
import path from 'node:path';

/** All files under dir as '/'-separated paths relative to dir, sorted. Missing dir → []. */
export function listFiles(dir) {
  const out = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(abs, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out.sort();
}

/** Writes the file only if its content differs. Returns true when it wrote. */
export function writeIfChanged(file, bytes) {
  if (fs.existsSync(file)) {
    const old = fs.readFileSync(file);
    if (old.length === bytes.length && old.equals(Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset, bytes.length))) return false;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return true;
}

/** Deletes files under root/<top> (for each top dir) whose root-relative path is not in `keep`, then empty directories. Returns the count removed. */
export function prune(root, tops, keep) {
  let n = 0;
  for (const top of tops) {
    const dir = path.join(root, top);
    for (const rel of listFiles(dir)) {
      if (keep.has(`${top}/${rel}`)) continue;
      fs.rmSync(path.join(dir, rel));
      n++;
    }
    removeEmptyDirs(dir);
  }
  return n;
}

function removeEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) removeEmptyDirs(path.join(dir, e.name));
  if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
}
