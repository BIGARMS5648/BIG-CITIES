// Build-menu thumbnails. Model renders come from one atlas (Task 24 writes it). The UI never asks
// the network for it: whoever mounts the UI hands it over (mountUI's `thumbs` option, or
// setThumbAtlas later), e.g. after the asset index declares one. Until then, and for any id the
// atlas lacks, the item's fallback icon is shown on a UI-pack tile.
//   atlas JSON  { "size": [W, H], "frames": { "<item id>": [x, y, w, h], ... } }  plus its image URL
import { signal } from '@preact/signals';
import { cx, cssVars } from '../kit/cx';
import { Icon } from './Icon';

export interface ThumbAtlas { image: string; size: [number, number]; frames: Record<string, [number, number, number, number]> }

/** Validates atlas JSON and pairs it with its image URL; anything malformed counts as no atlas. */
export function parseAtlas(raw: unknown, image: string): ThumbAtlas | null {
  if (typeof raw !== 'object' || raw === null || !image) return null;
  const r = raw as { size?: unknown; frames?: unknown };
  const okNums = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0);
  if (!okNums(r.size, 2) || typeof r.frames !== 'object' || r.frames === null) return null;
  const frames: ThumbAtlas['frames'] = {};
  for (const [id, f] of Object.entries(r.frames as Record<string, unknown>)) if (okNums(f, 4)) frames[id] = f as [number, number, number, number];
  return { image, size: r.size as [number, number], frames };
}

const atlas = signal<ThumbAtlas | null>(null);

/** Hands the UI a thumbnail atlas (or takes it away with null). */
export function setThumbAtlas(a: ThumbAtlas | null): void {
  atlas.value = a;
}

/** The atlas in use (so a caller can put the previous one back). */
export function currentThumbAtlas(): ThumbAtlas | null {
  return atlas.peek();
}

/** The atlas frame for `id`, if there is one. */
export function thumbFrame(id: string): { atlas: ThumbAtlas; frame: [number, number, number, number] } | null {
  const a = atlas.value;
  const f = a?.frames[id];
  return a && f ? { atlas: a, frame: f } : null;
}

export interface ThumbDef { id: string; icon: string }

/** An item's picture, `size` CSS units square (scaled by the UI size). */
export function Thumb({ def, size = 64, class: cls }: { def: ThumbDef; size?: number; class?: string }) {
  const hit = thumbFrame(def.id);
  if (hit) {
    const { atlas: a, frame: f } = hit;
    const k = size / Math.max(f[2], f[3]);
    return (
      <span
        class={cx('hud-thumb', 'hud-thumb--image', cls)}
        aria-hidden="true"
        style={cssVars({ '--s': size, '--bg': `url("${a.image}")`, '--bx': -f[0] * k, '--by': -f[1] * k, '--bw': a.size[0] * k, '--bh': a.size[1] * k })}
      />
    );
  }
  return (
    <span class={cx('hud-thumb', 'hud-thumb--icon', cls)} aria-hidden="true" style={cssVars({ '--s': size })}>
      <Icon path={def.icon} class="hud-thumb__icon" />
    </span>
  );
}
