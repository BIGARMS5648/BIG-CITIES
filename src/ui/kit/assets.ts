/** Where the 2D art lives. Relative so the build works from any path (`base: './'`). */
export const ASSET_BASE = './assets/';

/** CSS `url()` of a PNG under public/assets, e.g. `iconUrl('icons/game/pause')`. */
export function iconUrl(path: string): string {
  return `url("${ASSET_BASE}${path}.png")`;
}
