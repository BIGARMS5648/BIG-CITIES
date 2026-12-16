import { describe, expect, test } from 'vitest';
import { auditCredits, renderCreditsMd, type Credits } from './credits.mjs';

const entry = (over: Partial<Credits['entries'][0]> = {}) => ({
  id: 'a', title: 'A Pack', author: 'Au', source: 'https://x', license: 'CC0-1.0', date: '2026-12-16', files: ['ui/**'], ...over,
});
const ledger = (entries = [entry()], generated: string[] = ['manifest.json']): Credits => ({ entries, generated });

describe('auditCredits', () => {
  test('all files covered by entries or generated globs', () => {
    expect(auditCredits(ledger(), ['ui/a.png', 'manifest.json']).ok).toBe(true);
  });
  test('lists uncovered files', () => {
    const r = auditCredits(ledger(), ['ui/a.png', 'stray.txt']);
    expect(r.ok).toBe(false);
    expect(r.uncovered).toEqual(['stray.txt']);
  });
  test('an entry that matches no file is stale', () => {
    const r = auditCredits(ledger([entry(), entry({ id: 'b', files: ['gone/**'] })]), ['ui/a.png']);
    expect(r.stale).toEqual(['b']);
    expect(r.ok).toBe(false);
  });
  test('rejects licences outside the allowed list, missing fields and duplicate ids', () => {
    const r = auditCredits(ledger([entry({ license: 'CC-BY-NC-4.0' }), entry({ author: '' })]), ['ui/a.png']);
    expect(r.problems.join('\n')).toMatch(/not allowed/);
    expect(r.problems.join('\n')).toMatch(/missing "author"/);
    expect(r.problems.join('\n')).toMatch(/duplicate id/);
  });
});

describe('auditCredits with malformed files', () => {
  test('a non-array or non-string files value is reported, not thrown', () => {
    const bad = ledger([entry({ files: 'ui/**' as unknown as string[] }), entry({ id: 'c', files: [3 as unknown as string] })]);
    const r = auditCredits(bad, ['ui/a.png']);
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/"files" must be a non-empty list/);
    expect(r.uncovered).toEqual(['ui/a.png']);
  });
});

describe('renderCreditsMd', () => {
  test('groups by licence and sorts by title', () => {
    const md = renderCreditsMd(ledger([
      entry({ id: 'z', title: 'Zed', license: 'OFL-1.1' }),
      entry({ id: 'b', title: 'Beta' }),
      entry({ id: 'a', title: 'Alpha' }),
    ]));
    expect(md.indexOf('## CC0-1.0')).toBeLessThan(md.indexOf('## OFL-1.1'));
    expect(md.indexOf('Alpha')).toBeLessThan(md.indexOf('Beta'));
    expect(md).toContain('- **Alpha** by Au ([source](https://x)), downloaded 2026-12-16');
  });
});

describe('renderCreditsMd OFL note', () => {
  test('states where the OFL licence text is shipped', () => {
    expect(renderCreditsMd(ledger([entry({ license: 'OFL-1.1' })]))).toMatch(/licence text.*shipped next to it/);
    expect(renderCreditsMd(ledger())).not.toMatch(/shipped next to it/);
  });
});
