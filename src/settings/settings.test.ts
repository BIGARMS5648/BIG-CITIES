import { describe, expect, test } from 'vitest';
import { DEFAULT_KEYS, DEFAULT_SETTINGS, SETTINGS_KEY, isBinding, loadSettings, sanitizeSettings, saveSettings, type Settings } from './settings';

function memoryStore(initial?: string) {
  const map = new Map<string, string>();
  if (initial !== undefined) map.set(SETTINGS_KEY, initial);
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
}

const defaults = (): Settings => structuredClone(DEFAULT_SETTINGS) as Settings;

describe('loadSettings', () => {
  test('no storage or nothing stored gives the defaults', () => {
    expect(loadSettings(undefined)).toEqual(defaults());
    expect(loadSettings(memoryStore())).toEqual(defaults());
  });

  test('broken JSON gives all defaults', () => {
    expect(loadSettings(memoryStore('{"locale":"en",'))).toEqual(defaults());
    expect(loadSettings(memoryStore('null'))).toEqual(defaults());
    expect(loadSettings(memoryStore('[1,2]'))).toEqual(defaults());
  });

  test('a storage that throws gives the defaults', () => {
    const store = { getItem: () => { throw new Error('blocked'); }, setItem: () => {} };
    expect(loadSettings(store)).toEqual(defaults());
  });

  test('volumes and language survive a save and a reload', () => {
    const store = memoryStore();
    const s = { ...defaults(), locale: 'en' as const, volumes: { master: 0.3, music: 0, ambience: 1, sfx: 0.55, ui: 0.25 } };
    saveSettings(s, store);
    expect(loadSettings(store)).toEqual(s);
  });

  test('a full round trip of every field', () => {
    const store = memoryStore();
    const s: Settings = { locale: 'en', quality: 'low', renderScale: 0.75, uiScale: 1.25, volumes: { master: 1, music: 0.1, ambience: 0.2, sfx: 0.3, ui: 0.4 }, edgeScroll: true, autosaveMin: 0, palette: 'cb', keys: { ...DEFAULT_KEYS, pause: 'KeyP', bulldoze: 'Delete' } };
    saveSettings(s, store);
    expect(loadSettings(store)).toEqual(s);
  });

  test('saving into a throwing storage does not throw', () => {
    expect(() => saveSettings(defaults(), { getItem: () => null, setItem: () => { throw new Error('quota'); } })).not.toThrow();
  });
});

describe('sanitizeSettings: each field falls back alone', () => {
  const cases: [string, Record<string, unknown>, keyof Settings][] = [
    ['locale unknown', { locale: 'fr' }, 'locale'],
    ['locale wrong type', { locale: 1 }, 'locale'],
    ['quality unknown', { quality: 'extreme' }, 'quality'],
    ['renderScale not a choice', { renderScale: 0.6 }, 'renderScale'],
    ['renderScale string', { renderScale: '0.5' }, 'renderScale'],
    ['uiScale below range', { uiScale: 0.8 }, 'uiScale'],
    ['uiScale above range', { uiScale: 1.31 }, 'uiScale'],
    ['uiScale NaN', { uiScale: Number.NaN }, 'uiScale'],
    ['uiScale string', { uiScale: '1.1' }, 'uiScale'],
    ['edgeScroll wrong type', { edgeScroll: 'yes' }, 'edgeScroll'],
    ['autosave not a choice', { autosaveMin: 7 }, 'autosaveMin'],
    ['autosave negative', { autosaveMin: -5 }, 'autosaveMin'],
    ['palette unknown', { palette: 'mono' }, 'palette'],
    ['keys not an object', { keys: 'Space' }, 'keys'],
    ['volumes not an object', { volumes: [1, 1] }, 'volumes'],
  ];
  test.each(cases)('%s', (_name, patch, field) => {
    const s = sanitizeSettings({ ...defaults(), edgeScroll: true, ...patch });
    expect(s[field]).toEqual(DEFAULT_SETTINGS[field]);
    expect(s.edgeScroll).toBe(field === 'edgeScroll' ? false : true); // the other fields keep their values
  });

  test('bounds are inclusive', () => {
    expect(sanitizeSettings({ uiScale: 0.85 }).uiScale).toBe(0.85);
    expect(sanitizeSettings({ uiScale: 1.3 }).uiScale).toBe(1.3);
    expect(sanitizeSettings({ volumes: { master: 0, music: 1 } }).volumes).toMatchObject({ master: 0, music: 1 });
    for (const m of [0, 5, 10, 15, 30]) expect(sanitizeSettings({ autosaveMin: m }).autosaveMin).toBe(m);
  });

  test('each bus volume is checked on its own', () => {
    const v = sanitizeSettings({ volumes: { master: 2, music: -0.1, ambience: 'x', sfx: 0.5 } }).volumes;
    expect(v).toEqual({ ...DEFAULT_SETTINGS.volumes, sfx: 0.5 });
  });

  test('unknown keys are dropped', () => {
    const s = sanitizeSettings({ ...defaults(), cheat: true, __proto__: { polluted: 1 }, volumes: { master: 0.5, extra: 1 }, keys: { pause: 'KeyP', fly: 'KeyF' } });
    expect(Object.keys(s).sort()).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
    expect(Object.keys(s.volumes).sort()).toEqual(['ambience', 'master', 'music', 'sfx', 'ui']);
    expect(Object.keys(s.keys).sort()).toEqual(Object.keys(DEFAULT_KEYS).sort());
    expect(s.keys.pause).toBe('KeyP');
    expect((s as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('an invalid binding falls back to that action default', () => {
    const k = sanitizeSettings({ keys: { pause: 'P', rotate: 'Ctrl+', undo: 42, bulldoze: 'KeyX' } }).keys;
    expect(k).toEqual({ ...DEFAULT_KEYS, bulldoze: 'KeyX' });
  });

  test('two actions on one key both go back to their defaults', () => {
    const k = sanitizeSettings({ keys: { rotate: 'KeyX', bulldoze: 'KeyX' } }).keys;
    expect(k.rotate).toBe(DEFAULT_KEYS.rotate);
    expect(k.bulldoze).toBe(DEFAULT_KEYS.bulldoze);
  });

  test('an action on a camera key goes back to its default', () => {
    expect(sanitizeSettings({ keys: { rotate: 'KeyW' } }).keys.rotate).toBe(DEFAULT_KEYS.rotate);
  });
});

describe('isBinding', () => {
  test.each(['Space', 'KeyA', 'Digit0', 'F5', 'F12', 'Ctrl+KeyZ', 'Ctrl+Shift+KeyZ', 'Shift+Alt+Digit3', 'Escape', 'Numpad5'])('%s is a binding', (k) => expect(isBinding(k)).toBe(true));
  test.each(['', 'a', 'KeyAA', 'Shift+Ctrl+KeyZ', 'F13', 'Ctrl+', 'Meta+KeyA', 'MouseLeft'])('%s is not', (k) => expect(isBinding(k)).toBe(false));
});

describe('renderScale', () => {
  test('settings saved before render resolution existed load with 100 %', () => {
    const { renderScale: _omit, ...old } = { ...DEFAULT_SETTINGS, renderScale: 0.5 };
    expect(sanitizeSettings({ ...old, quality: 'high' })).toMatchObject({ renderScale: 1, quality: 'high' });
  });
  test.each([1, 0.75, 0.5])('%s is kept', (v) => {
    expect(sanitizeSettings({ renderScale: v }).renderScale).toBe(v);
  });
});
