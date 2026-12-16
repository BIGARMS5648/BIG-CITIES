import type { ButtonHTMLAttributes } from 'preact';
import { cx, cssVars } from './cx';
import { playHover, playUi } from './sound';
import { iconUrl } from './assets';
import type { ButtonSize, ButtonVariant, ForcedState } from './Button';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'size' | 'class' | 'className' | 'icon' | 'label'> {
  /** Icon art path under assets/ without extension, e.g. `icons/game/pause`. */
  icon: string;
  /** Accessible name (also the tooltip text for assistive tech). Required: an icon alone says nothing. */
  label: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** `round` is for transport-style controls (pause / play / fast). */
  shape?: 'square' | 'round';
  pressed?: boolean;
  'data-state'?: ForcedState;
  disabled?: boolean;
  class?: string;
}

export function IconButton({ icon, label, variant = 'secondary', size = 'md', shape = 'square', pressed, class: cls, onClick, onPointerEnter, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      aria-label={label}
      aria-pressed={pressed}
      class={cx('bc-btn', 'bc-iconbtn', `bc-btn--${variant}`, `bc-btn--${size}`, `bc-iconbtn--${shape}`, pressed && 'is-pressed', cls)}
      onPointerEnter={(e) => {
        if (!rest.disabled && e.pointerType === 'mouse') playHover();
        onPointerEnter?.(e);
      }}
      onClick={(e) => {
        if (rest.disabled) return;
        playUi('click');
        onClick?.(e);
      }}
    >
      <span class="bc-btn__art" aria-hidden="true" />
      <span class="bc-btn__label">
        <span class="bc-icon bc-icon--lg" aria-hidden="true" style={cssVars({ '--icon': iconUrl(icon) })} />
      </span>
    </button>
  );
}
