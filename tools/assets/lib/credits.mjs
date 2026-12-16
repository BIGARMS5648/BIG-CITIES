// Credits ledger logic: which files are covered, which entries are stale, and CREDITS.md rendering.
import { matchGlob } from './glob.mjs';

export const ALLOWED_LICENSES = ['CC0-1.0', 'CC-BY-4.0', 'CC-BY-3.0', 'MIT', 'Apache-2.0', 'OFL-1.1'];
const FIELDS = ['id', 'title', 'author', 'source', 'license', 'date'];

/** Checks the ledger against the file list (paths relative to public/assets/). */
export function auditCredits(credits, files) {
  const problems = [];
  const entries = Array.isArray(credits?.entries) ? credits.entries : [];
  const generated = Array.isArray(credits?.generated) ? credits.generated : [];
  const ids = new Set();
  for (const e of entries) {
    for (const f of FIELDS) if (typeof e[f] !== 'string' || !e[f]) problems.push(`entry ${JSON.stringify(e.id)}: missing "${f}"`);
    if (!Array.isArray(e.files) || !e.files.length || !e.files.every((g) => typeof g === 'string')) problems.push(`entry ${JSON.stringify(e.id)}: "files" must be a non-empty list of glob strings`);
    if (e.license && !ALLOWED_LICENSES.includes(e.license))
      problems.push(`entry ${JSON.stringify(e.id)}: licence ${JSON.stringify(e.license)} is not allowed (${ALLOWED_LICENSES.join(', ')})`);
    if (ids.has(e.id)) problems.push(`entry ${JSON.stringify(e.id)}: duplicate id`);
    ids.add(e.id);
  }
  const globsOf = (e) => (Array.isArray(e.files) ? e.files.filter((g) => typeof g === 'string') : []);
  const covers = (globs, file) => globs.some((g) => matchGlob(g, file));
  const uncovered = files.filter((f) => !covers(generated, f) && !entries.some((e) => covers(globsOf(e), f)));
  const stale = entries.filter((e) => Array.isArray(e.files) && e.files.length && !files.some((f) => covers(globsOf(e), f))).map((e) => e.id);
  return { problems, uncovered, stale, ok: !problems.length && !uncovered.length && !stale.length };
}

/** CREDITS.md text: grouped by licence, then alphabetical by title. Deterministic. */
export function renderCreditsMd(credits) {
  const byLicense = new Map();
  for (const e of credits.entries) {
    if (!byLicense.has(e.license)) byLicense.set(e.license, []);
    byLicense.get(e.license).push(e);
  }
  const out = [
    '# Credits',
    '',
    'Every picture, model, font and sound shipped in `public/assets/` comes from the works below.',
    'This file is generated from `assets-src/credits.json` by `npm run audit:credits -- --write`; do not edit it by hand.',
    '',
  ];
  for (const license of [...byLicense.keys()].sort()) {
    out.push(`## ${license}`, '');
    const list = byLicense.get(license).sort((a, b) => a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id, 'en'));
    for (const e of list) out.push(`- **${e.title}** by ${e.author} ([source](${e.source})), downloaded ${e.date}`);
    if (license === 'OFL-1.1') out.push('', 'The licence text and copyright notice for each OFL-1.1 font are shipped next to it in `public/assets/fonts/` (Pretendard: `pretendard-license.txt`).');
    out.push('');
  }
  return out.join('\n');
}
