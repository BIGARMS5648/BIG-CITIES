import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AMBIENCE, MUSIC, type AmbienceLayer, type MusicMood } from './music';

const audio = resolve(__dirname, '../../public/assets/audio');
const credits = JSON.parse(readFileSync(resolve(__dirname, '../../assets-src/credits.json'), 'utf8')) as {
  entries: Array<{ id: string; license: string; files: string[] }>;
};

/** Public-assets-relative paths covered by the credits ledger (the ledger's globs are exact paths for audio). */
function creditedLicence(file: string): string | undefined {
  return credits.entries.find((e) => e.files.includes(file))?.license;
}

const ALL_LAYERS: AmbienceLayer[] = ['traffic', 'nature', 'water', 'wind', 'city'];
/**
 * Layers for which no acceptable CC0 loop exists on opengameart.org (see the task 23A report). The second test
 * below fails as soon as one of them gets a file, so this list cannot go stale.
 */
const UNSOURCED: AmbienceLayer[] = ['city'];

describe('MUSIC table', () => {
  it('points every track at an existing file', () => {
    expect(MUSIC.length).toBeGreaterThanOrEqual(4);
    for (const t of MUSIC) expect(existsSync(resolve(audio, 'music', t.file)), `${t.id}: ${t.file}`).toBe(true);
  });

  it('has unique ids and files, and a real title and author for each track', () => {
    expect(new Set(MUSIC.map((t) => t.id)).size).toBe(MUSIC.length);
    expect(new Set(MUSIC.map((t) => t.file)).size).toBe(MUSIC.length);
    for (const t of MUSIC) {
      expect(t.title.trim(), t.id).not.toBe('');
      expect(t.author.trim(), t.id).not.toBe('');
      expect(t.file, t.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*\.mp3$/);
    }
  });

  it('covers the moods: at least 2 calm, 1 busy, 1 night', () => {
    const count = (m: MusicMood) => MUSIC.filter((t) => t.mood === m).length;
    expect(count('calm')).toBeGreaterThanOrEqual(2);
    expect(count('busy')).toBeGreaterThanOrEqual(1);
    expect(count('night')).toBeGreaterThanOrEqual(1);
  });

  it('credits every file under a CC0-1.0 entry', () => {
    for (const t of MUSIC) expect(creditedLicence(`audio/music/${t.file}`), t.id).toBe('CC0-1.0');
  });
});

describe('AMBIENCE table', () => {
  const entries = Object.entries(AMBIENCE) as Array<[AmbienceLayer, string]>;

  it('points every layer at an existing file', () => {
    for (const [layer, file] of entries) expect(existsSync(resolve(audio, 'ambience', file)), `${layer}: ${file}`).toBe(true);
  });

  it('has a loop for every layer that could be sourced, each file used once', () => {
    for (const layer of ALL_LAYERS.filter((l) => !UNSOURCED.includes(l))) expect(AMBIENCE[layer], layer).toBeTruthy();
    expect(new Set(entries.map(([, f]) => f)).size).toBe(entries.length);
  });

  it('has no stale entry in the list of unsourced layers', () => {
    for (const layer of UNSOURCED) expect(AMBIENCE[layer], `${layer} now has a file: remove it from UNSOURCED`).toBeUndefined();
  });

  it('credits every file under a CC0-1.0 entry', () => {
    for (const [layer, file] of entries) expect(creditedLicence(`audio/ambience/${file}`), layer).toBe('CC0-1.0');
  });
});
