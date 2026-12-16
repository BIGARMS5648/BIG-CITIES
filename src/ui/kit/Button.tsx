import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { cx, cssVars } from './cx';
import { playHover, playUi } from './sound';
import { iconUrl } from './assets';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';
export type ForcedState = 'hover' | 'pressed' | 'focus';

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'size' | 'class' | 'className' | 'icon'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Optional leading icon, e.g. `icons/game/save`. */
  icon?: string;
  /** Held-down look for toggled tools; also exposed as aria-pressed. */
  pressed?: boolean;
  /** Forces a visual state (used by the gallery so screenshots need no real hovering). */
  'data-state'?: ForcedState;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
  class?: string;
  children?: ComponentChildren;
}

export function Button({ variant = 'secondary', size = 'md', icon, pressed, class: cls, children, onClick, onPointerEnter, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      {...rest}
      aria-pressed={pressed}
      class={cx('bc-btn', `bc-btn--${variant}`, `bc-btn--${size}`, pressed && 'is-pressed', cls)}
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
        {icon && <span class="bc-icon" aria-hidden="true" style={cssVars({ '--icon': iconUrl(icon) })} />}
        {children}
      </span>
    </button>
  );
}
