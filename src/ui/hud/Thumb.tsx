// Build-menu thumbnails. Model renders come from one atlas (Task 24 writes it):
//   assets/thumbs/atlas.json  { "size": [W, H], "frames": { "<item id>": [x, y, w, h], ... } }
//   assets/thumbs/atlas.webp
// Until an id is in the atlas (or when the atlas is missing or broken) the item's fallback icon is
// shown on a UI-pack tile. Loading is attempted once and fails silently.
import { signal } from '@preact/signals';
import { cx, cssVars } from '../kit/cx';
import { ASSET_BASE } from '../kit/assets';
import { Icon } from './Icon';

export interface ThumbAtlas { size: [number, number]; frames: Record<string, [number, number, number, number]> }

/** Validates the atlas JSON; anything malformed counts as no atlas. */
export function parseAtlas(raw: unknown): ThumbAtlas | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as { size?: unknown; frames?: unknown };
  const okNums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0);
  if (!okNums(r.size, 2) || typeof r.frames !== 'object' || r.frames === null) return null;
  const frames: ThumbAtlas['frames'] = {};
  for (const [id, f] of Object.entries(r.frames as Record<string, unknown>)) if (okNums(f, 4)) frames[id] = f as [number, number, number, number];
  return { size: r.size as [number, number], frames };
}

const atlas = signal<ThumbAtlas | null>(null);
let requested = false;

function loadAtlasOnce(): void {
  if (requested || typeof fetch !== 'function') return;
  requested = true;
  fetch(`${ASSET_BASE}thumbs/atlas.json`)
    .then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null))
    .then((json) => (atlas.value = parseAtlas(json)))
    .catch(() => (atlas.value = null));
}

export interface ThumbDef { id: string; icon: string }

/** An item's picture, `size` CSS units square (scaled by the UI size). */
export function Thumb({ def, size = 64, class: cls }: { def: ThumbDef; size?: number; class?: string }) {
  loadAtlasOnce();
  const a = atlas.value;
  const f = a?.frames[def.id];
  if (a && f) {
    const k = size / Math.max(f[2], f[3]);
    return (
      <span
        class={cx('hud-thumb', 'hud-thumb--image', cls)}
        aria-hidden="true"
        style={cssVars({ '--s': size, '--bg': `url("${ASSET_BASE}thumbs/atlas.webp")`, '--bx': -f[0] * k, '--by': -f[1] * k, '--bw': a.size[0] * k, '--bh': a.size[1] * k })}
      />
    );
  }
  return (
    <span class={cx('hud-thumb', 'hud-thumb--icon', cls)} aria-hidden="true" style={cssVars({ '--s': size })}>
      <Icon path={def.icon} class="hud-thumb__icon" />
    </span>
  );
}
