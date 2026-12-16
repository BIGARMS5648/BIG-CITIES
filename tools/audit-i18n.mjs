// Checks the translation tables and their use:
//   1. ko and en define exactly the same keys                          (fail)
//   2. every t('literal') under src/ names an existing key             (fail)
//   3. JSX text and title/aria-label/placeholder/alt literals bypassing t()   (fail)
//   4. keys that nothing references                                    (warning)
//
//   node tools/audit-i18n.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareKeys, extractTCalls, findUnusedKeys, findUntranslatedText } from './lib/i18n-audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const TABLES = path.join(SRC, 'content/i18n');

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

const keysOf = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/^\s*'([^'\n]+)'\s*:/gm)].map((m) => m[1]);
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

function main() {
  const ko = keysOf(path.join(TABLES, 'ko.ts'));
  const en = keysOf(path.join(TABLES, 'en.ts'));
  const known = new Set(ko);
  const failures = [];
  const warnings = [];

  const { missingInEn, missingInKo } = compareKeys(ko, en);
  for (const k of missingInEn) failures.push(`key "${k}" is in ko.ts but not in en.ts`);
  for (const k of missingInKo) failures.push(`key "${k}" is in en.ts but not in ko.ts`);

  const files = walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f));
  const usageSources = [];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    if (file !== path.join(TABLES, 'ko.ts') && file !== path.join(TABLES, 'en.ts')) usageSources.push(source); // the tables themselves do not count as use
    for (const { key, line } of extractTCalls(source)) {
      if (!known.has(key)) failures.push(`${rel(file)}:${line} t('${key}') is not defined in ko.ts`);
    }
    if (file.endsWith('.tsx')) {
      for (const f of findUntranslatedText(source)) {
        const what = f.kind === 'attribute' ? 'attribute text' : 'JSX text';
        failures.push(`${rel(file)}:${f.line} ${what} "${f.text}" is not wrapped in t()`);
      }
    }
  }

  for (const k of findUnusedKeys(ko, usageSources)) warnings.push(`key "${k}" is not referenced`);

  for (const w of warnings) console.warn(`warning: ${w}`);
  if (failures.length) {
    console.error(`audit:i18n failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`audit:i18n ok: ${ko.length} keys, ${files.length} source files, ${warnings.length} warning(s)`);
}

try {
  main();
} catch (err) {
  console.error(`audit:i18n failed: ${err.message}`);
  process.exit(1);
}
