/** Pure helpers behind the kit components (kept free of DOM so they can be unit-tested). */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function decimalsOf(step: number): number {
  const s = String(step);
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

/** Rounds `value` onto the `step` grid anchored at `min`, clamped to [min, max]; `max` stays reachable. */
export function snapValue(value: number, min: number, max: number, step: number): number {
  const v = clamp(value, min, max);
  if (step <= 0) return v;
  const snapped = min + Math.round((v - min) / step) * step;
  const fixed = Number(snapped.toFixed(decimalsOf(step) + 2));
  return clamp(fixed, min, max);
}

export function ratioToValue(ratio: number, min: number, max: number, step: number): number {
  return snapValue(min + clamp(ratio, 0, 1) * (max - min), min, max, step);
}

export function valueToRatio(value: number, min: number, max: number): number {
  return max > min ? clamp((value - min) / (max - min), 0, 1) : 0;
}

/** The value a key press moves a slider to, or null when the key is not a slider key. */
export function sliderKeyValue(key: string, shift: boolean, value: number, min: number, max: number, step: number): number | null {
  const unit = step * (shift ? 10 : 1);
  switch (key) {
    case 'ArrowRight':
    case 'ArrowUp':
      return snapValue(value + unit, min, max, step);
    case 'ArrowLeft':
    case 'ArrowDown':
      return snapValue(value - unit, min, max, step);
    case 'PageUp':
      return snapValue(value + step * 10, min, max, step);
    case 'PageDown':
      return snapValue(value - step * 10, min, max, step);
    case 'Home':
      return min;
    case 'End':
      return max;
    default:
      return null;
  }
}

/** The tab to focus after `key`, skipping disabled tabs and wrapping; null when the key is not handled or nothing is enabled. */
export function nextTabIndex(key: string, current: number, disabled: readonly boolean[]): number | null {
  const n = disabled.length;
  const firstEnabled = disabled.findIndex((d) => !d);
  if (firstEnabled < 0) return null;
  const step = (dir: 1 | -1) => {
    for (let k = 1; k <= n; k++) {
      const i = (current + dir * k + n * k) % n;
      if (!disabled[i]) return i;
    }
    return null;
  };
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return step(1);
    case 'ArrowLeft':
    case 'ArrowUp':
      return step(-1);
    case 'Home':
      return firstEnabled;
    case 'End':
      return disabled.lastIndexOf(false);
    default:
      return null;
  }
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type TooltipSide = 'top' | 'bottom';

/** Top-left of a tooltip next to `anchor`: above when it fits, else below, always clamped inside the viewport. */
export function placeTooltip(
  anchor: Box,
  tip: { width: number; height: number },
  view: { width: number; height: number },
  gap: number,
  margin: number,
): { x: number; y: number; side: TooltipSide } {
  const x = clamp(anchor.x + anchor.width / 2 - tip.width / 2, margin, Math.max(margin, view.width - tip.width - margin));
  const above = anchor.y - tip.height - gap;
  const below = anchor.y + anchor.height + gap;
  const maxY = Math.max(margin, view.height - tip.height - margin);
  let side: TooltipSide;
  if (above >= margin) side = 'top';
  else if (below <= maxY) side = 'bottom';
  else side = anchor.y > view.height - (anchor.y + anchor.height) ? 'top' : 'bottom';
  return { x, y: clamp(side === 'top' ? above : below, margin, maxY), side };
}
