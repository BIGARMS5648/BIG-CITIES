import type { ComponentChildren, InputHTMLAttributes } from 'preact';
import { cx } from './cx';
import { playHover, playUi } from './sound';

export interface ToggleProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'class' | 'className' | 'label' | 'size'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible label; clicking it toggles too. */
  label?: ComponentChildren;
  disabled?: boolean;
  'data-state'?: 'hover' | 'focus';
  class?: string;
}

export function Toggle({ checked, onChange, label, disabled, class: cls, 'data-state': forced, ...rest }: ToggleProps) {
  return (
    <label
      class={cx('bc-toggle', checked && 'is-checked', disabled && 'is-disabled', cls)}
      data-state={forced}
      onPointerEnter={(e) => {
        if (!disabled && e.pointerType === 'mouse') playHover();
      }}
    >
      <input
        {...rest}
        class="bc-toggle__input"
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          playUi('toggle');
          onChange((e.currentTarget as HTMLInputElement).checked);
        }}
        onKeyDown={(e) => {
          // Space toggles natively; Enter does the same for keyboard users.
          if (e.key === 'Enter' && !disabled) {
            e.preventDefault();
            playUi('toggle');
            onChange(!checked);
          }
        }}
      />
      <span class="bc-toggle__box" aria-hidden="true" />
      {label != null && <span class="bc-toggle__label">{label}</span>}
    </label>
  );
}
