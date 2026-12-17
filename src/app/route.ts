// Page routing from the query string. Pure: `parseRoute` reads only its argument.
//   (none)            a new game (`?preset=valley&seed=1&sandbox=1`)
//   ?gallery          the UI component gallery (also `?scene=gallery`)
//   ?load=<slot>      load a save slot (`auto-0`, `manual-3`, ...)
//   ?scene=<name>     a development / screenshot scene (`game-<preset>` starts a real game)
// Shared options: `?quality=`, `?inline=1` (simulation on the main thread), `?lang=ko|en`, `?scale=`.
import type { Locale } from '../content/i18n';
import type { HostMode } from '../host/simHost';
import { parseQuality, type QualityId } from '../render/quality';
import { PRESET_IDS } from '../sim/mapgen/presets';
import type { GameStart } from './game';

export const DEFAULT_PRESET = 'valley';
export const DEFAULT_SEED = 1;

export interface RouteOptions {
  quality: QualityId;
  mode: HostMode;
  locale?: Locale;
  uiScale?: number;
}

export type Route = RouteOptions &
  ({ kind: 'gallery' } | { kind: 'scene'; name: string } | { kind: 'game'; start: GameStart | { loadSlot: string } });

/** Whole number the URL may carry for a seed; anything else is an error the player can read. */
export function parseSeed(raw: string | null): number {
  if (raw === null || raw === '') return DEFAULT_SEED;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`invalid seed "${raw}" (expected a whole number)`);
  return n;
}

/** Throws an Error (shown by the start-failure notice) for an unknown preset or an invalid seed. */
export function parseRoute(search: string): Route {
  const p = new URLSearchParams(search);
  const lang = p.get('lang');
  const scale = Number(p.get('scale'));
  const options: RouteOptions = {
    quality: parseQuality(p.get('quality')),
    mode: p.get('inline') === '1' ? 'inline' : 'worker',
    ...(lang === 'ko' || lang === 'en' ? { locale: lang } : {}),
    ...(p.get('scale') !== null && Number.isFinite(scale) && scale > 0 ? { uiScale: scale } : {}),
  };
  const scene = p.get('scene');
  if (p.has('gallery') || scene === 'gallery') return { ...options, kind: 'gallery' };
  if (scene) return { ...options, kind: 'scene', name: scene };
  const load = p.get('load');
  if (load) return { ...options, kind: 'game', start: { loadSlot: load } };
  const preset = p.get('preset') ?? DEFAULT_PRESET;
  if (!(PRESET_IDS as readonly string[]).includes(preset)) {
    throw new Error(`unknown map preset "${preset}" (known: ${PRESET_IDS.join(', ')})`);
  }
  const start: GameStart = {
    seed: parseSeed(p.get('seed')),
    preset: preset as (typeof PRESET_IDS)[number],
    sandbox: p.get('sandbox') === '1',
  };
  return { ...options, kind: 'game', start };
}
