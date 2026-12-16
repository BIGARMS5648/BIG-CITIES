import { describe, expect, test } from 'vitest';
import { checkOgaSource, isOgaSource, localFileName } from './oga.mjs';

const good = {
  slug: 'lofi-compilation',
  kind: 'music',
  page: 'https://opengameart.org/content/lofi-compilation',
  license: 'CC0-1.0',
  files: [{ url: 'https://opengameart.org/sites/default/files/A%20cup%20of%20tea_0.mp3', sha256: 'a'.repeat(64) }, { url: 'https://opengameart.org/sites/default/files/Cue_0.mp3' }],
};
const withFiles = (url: string) => ({ ...good, files: [{ url }] });

describe('localFileName', () => {
  test('decodes the URL and keeps only safe characters', () => {
    expect(localFileName('https://opengameart.org/sites/default/files/A%20cup%20of%20tea_0.mp3')).toBe('A_cup_of_tea_0.mp3');
    expect(localFileName('https://opengameart.org/sites/default/files/Etirwer%20%28Looped%29_0.ogg')).toBe('Etirwer_Looped_0.ogg');
  });
  test('a path-escape in the name is refused or flattened, never kept', () => {
    expect(() => localFileName('https://opengameart.org/sites/default/files/..%2F..%2Fevil.mp3')).toThrow(/cannot derive/);
    expect(localFileName('https://opengameart.org/sites/default/files/a%2F..%2Fevil.mp3')).toBe('a_.._evil.mp3');
    expect(() => localFileName('https://opengameart.org/sites/default/files/')).toThrow(/cannot derive/);
  });
});

describe('checkOgaSource', () => {
  test('accepts a well-formed source', () => {
    expect(() => checkOgaSource(good)).not.toThrow();
    expect(isOgaSource(good)).toBe(true);
    expect(isOgaSource({ kind: 'kit' })).toBe(false);
  });
  test.each([
    ['another host', { ...good, page: 'https://example.com/content/lofi-compilation' }],
    ['plain http', { ...good, page: 'http://opengameart.org/content/lofi-compilation' }],
    ['a look-alike host', { ...good, page: 'https://opengameart.org.evil.example/content/lofi-compilation' }],
    ['a page that is not the slug', { ...good, page: 'https://opengameart.org/content/other' }],
    ['a licence other than CC0', { ...good, license: 'CC-BY-4.0' }],
    ['no files', { ...good, files: [] }],
    ['a download on another host', withFiles('https://cdn.example.com/sites/default/files/a.mp3')],
    ['a download outside /sites/default/files/', withFiles('https://opengameart.org/a.mp3')],
    ['a download with a query string', withFiles('https://opengameart.org/sites/default/files/a.mp3?token=1')],
    ['a download with credentials', withFiles('https://user:pw@opengameart.org/sites/default/files/a.mp3')],
    ['a bad hash', { ...good, files: [{ url: good.files[1].url, sha256: 'xyz' }] }],
    ['a kit kind', { ...good, kind: 'kit' }],
    ['two files with one local name', { ...good, files: [{ url: 'https://opengameart.org/sites/default/files/a b.mp3' }, { url: 'https://opengameart.org/sites/default/files/a%20b.mp3' }] }],
  ])('rejects %s', (_name, source) => {
    expect(() => checkOgaSource(source)).toThrow();
  });
});
