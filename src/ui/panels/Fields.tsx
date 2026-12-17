// Small form pieces shared by the panels and screens, built from kit buttons and the UI-pack input frame.
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { Button } from '../kit/Button';
import { cx } from '../kit/cx';

export interface Choice<T extends string | number> { value: T; label: ComponentChildren }

/** One-of-several choice as a row of buttons; the chosen one is held down. */
export function Segmented<T extends string | number>({ label, choices, value, onChange, class: cls }: { label: string; choices: readonly Choice<T>[]; value: T; onChange: (v: T) => void; class?: string }) {
  return (
    <div class={cx('hud-seg', cls)} role="group" aria-label={label}>
      {choices.map((c) => (
        <Button key={String(c.value)} size="sm" variant={c.value === value ? 'primary' : 'secondary'} pressed={c.value === value} onClick={() => c.value !== value && onChange(c.value)}>
          {c.label}
        </Button>
      ))}
    </div>
  );
}

/** A labelled text field on the UI pack's input frame. */
export function TextField({ label, value, onInput, class: cls, maxLength, inputMode }: { label: string; value: string; onInput: (v: string) => void; class?: string; maxLength?: number; inputMode?: 'numeric' | 'text' }) {
  const id = useId();
  return (
    <div class={cx('hud-field', cls)}>
      <label class="hud-field__label" for={id}>
        {label}
      </label>
      <span class="hud-input">
        <input id={id} maxLength={maxLength} inputMode={inputMode} autoComplete="off" spellcheck={false} class="hud-input__el" type="text" value={value} onInput={(e) => onInput((e.currentTarget as HTMLInputElement).value)} />
      </span>
    </div>
  );
}

/** A setting row: label (and an optional hint) at the left, the control at the right. */
export function SettingRow({ label, hint, children, id }: { label: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren; id?: string }) {
  return (
    <div class="hud-setrow">
      <div class="hud-setrow__text">
        <span class="hud-setrow__label" id={id}>
          {label}
        </span>
        {hint && <span class="hud-setrow__hint">{hint}</span>}
      </div>
      <div class="hud-setrow__control">{children}</div>
    </div>
  );
}
