// Checks that every file in public/assets/ is covered by assets-src/credits.json, that no entry is stale,
// that licences are allowed, and that CREDITS.md matches the ledger.
//
//   node tools/audit-credits.mjs [--write]     --write regenerates CREDITS.md first
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditCredits, renderCreditsMd } from './assets/lib/credits.mjs';
import { listFiles } from './assets/lib/files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CREDITS = path.join(ROOT, 'assets-src/credits.json');
const CREDITS_MD = path.join(ROOT, 'CREDITS.md');

function main() {
  const credits = JSON.parse(fs.readFileSync(CREDITS, 'utf8'));
  const md = renderCreditsMd(credits);
  if (process.argv.includes('--write')) {
    fs.writeFileSync(CREDITS_MD, md);
    console.log('CREDITS.md written');
  }
  const files = listFiles(path.join(ROOT, 'public/assets'));
  const r = auditCredits(credits, files);
  const failures = [...r.problems];
  if (r.uncovered.length) failures.push(`${r.uncovered.length} file(s) in public/assets/ are not covered by credits.json:`, ...r.uncovered.slice(0, 50).map((f) => `  ${f}`), ...(r.uncovered.length > 50 ? [`  ... and ${r.uncovered.length - 50} more`] : []));
  if (r.stale.length) failures.push(`entries that match no file: ${r.stale.join(', ')}`);
  if (!fs.existsSync(CREDITS_MD) || fs.readFileSync(CREDITS_MD, 'utf8') !== md) failures.push('CREDITS.md is out of date; run: npm run audit:credits -- --write');
  if (failures.length) {
    console.error(`audit:credits failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`audit:credits ok: ${files.length} files, ${credits.entries.length} entries`);
}

try {
  main();
} catch (err) {
  console.error(`audit:credits failed: ${err.message}`);
  process.exit(1);
}
