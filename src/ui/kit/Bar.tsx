import type { HTMLAttributes } from 'preact';
import { cx, cssVars } from './cx';

export type BarLevel = 'info' | 'good' | 'warn' | 'bad' | 'neutral';

export interface BarProps extends Omit<HTMLAttributes<HTMLDivElement>, 'class' | 'className' | 'size'> {
  /** 0..1 */
  value: number;
  /** Optional second value drawn lighter behind the main fill (a preview or a target). */
  ghost?: number;
  level?: BarLevel;
  size?: 'sm' | 'md';
  /** Text exposed to assistive technology, e.g. "Power 80%". */
  'aria-label'?: string;
  class?: string;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

export function Bar({ value, ghost, level = 'info', size = 'md', class: cls, ...rest }: BarProps) {
  const v = clamp01(value);
  return (
    <div
      {...rest}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v * 100)}
      class={cx('bc-bar', `bc-bar--${size}`, `bc-bar--${level}`, cls)}
    >
      <span class="bc-bar__rail" />
      {ghost != null && <span class="bc-bar__fill bc-bar__fill--ghost" style={cssVars({ '--v': clamp01(ghost) })} />}
      {v > 0 && <span class="bc-bar__fill" style={cssVars({ '--v': v })} />}
    </div>
  );
}
